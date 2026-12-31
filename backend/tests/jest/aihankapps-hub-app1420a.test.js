'use strict';
// 看板卡 1420 A 段 hub-app 測試接進現有 Jest（Mac 審查第 3 項）。
const fs = require('fs');
const path = require('path');
const { DeviceSessionStore, MAX_AGE_MS } = require('../../../hub-app/lib/device-session');
const { BadgeState } = require('../../../hub-app/lib/badge-state');

describe('hub-app device session (1420 A)', () => {
  test('server stores only hashes, 400d cap, revoke one/all, rotate invalidates', () => {
    let clock = 1700000000000;
    const store = new DeviceSessionStore({ now: () => clock });
    const a = store.issue('phone'); const b = store.issue('tablet');
    const dump = JSON.stringify(store.dumpHashes()) + JSON.stringify(store.list());
    expect(dump).not.toContain(a.token);
    expect(store.dumpHashes().every((h) => /^[0-9a-f]{64}$/.test(h))).toBe(true);
    expect(a.device.expiresAt - a.device.createdAt).toBe(MAX_AGE_MS);
    clock += 24 * 3600 * 1000;
    expect(store.touch(a.token).expiresAt).toBe(clock + MAX_AGE_MS);
    expect(store.revokeOne(a.device.id)).toBeTruthy();
    expect(store.touch(a.token)).toBeNull();
    expect(store.touch(b.token)).toBeTruthy();
    store.rotatePasscode();
    expect(store.touch(b.token)).toBeNull();
  });
});

describe('hub-app badge state (1420 A)', () => {
  test('unknown keeps last, late push does not regress, true 0 clears', () => {
    const s = new BadgeState();
    const g = { identity: 'admin:u1', generation: 'gen-a' };
    expect(s.apply({ count: 9, generatedAt: 1, ...g }).count).toBeNull(); // 未建立世代不套用
    s.establish(g);
    expect(s.apply({ count: 0, generatedAt: 1, ...g }).showBadge).toBe(false);
    expect(s.apply({ count: 3, generatedAt: 2, ...g }).count).toBe(3);
    expect(s.apply({ count: null, generatedAt: 3, ...g }).count).toBe(3);
    expect(s.apply({ count: 2, generatedAt: 4, ...g }).count).toBe(2);
    expect(s.apply({ count: 3, generatedAt: 3, ...g }).count).toBe(2);
    expect(s.apply({ count: 0, generatedAt: 5, ...g }).showBadge).toBe(false);
  });
  test('0→3→2→0 isolation, logout clear, account switch resets generatedAt baseline', () => {
    const s = new BadgeState();
    const g1 = { identity: 'admin:u1', generation: 'gen-u1' };
    s.establish(g1);
    expect(s.apply({ count: 0, generatedAt: 10, ...g1 }).count).toBe(0);
    expect(s.apply({ count: 3, generatedAt: 20, ...g1 }).count).toBe(3);
    expect(s.apply({ count: 2, generatedAt: 30, ...g1 }).count).toBe(2);
    expect(s.apply({ count: 0, generatedAt: 40, ...g1 }).showBadge).toBe(false);
    s.apply({ count: 5, generatedAt: 50, ...g1 });
    expect(s.clear()).toMatchObject({ count: 0, generatedAt: null, identity: null, generation: null, showBadge: false });
    // 登出後舊世代延遲更新不套用；換帳號新世代重置基準
    expect(s.apply({ count: 7, generatedAt: 999, ...g1 }).count).toBe(0);
    s.establish({ identity: 'admin:u2', generation: 'gen-u2' });
    expect(s.apply({ count: 7, generatedAt: 999, ...g1 }).count).toBeNull();
    expect(s.apply({ count: 1, generatedAt: 55, identity: 'admin:u2', generation: 'gen-u2' }).count).toBe(1);
  });
  test('Dot剩兩項2: cross-login clear/update isolation, retired generation cannot overwrite', () => {
    const s = new BadgeState();
    const a = { identity: 'admin:u1', generation: 'gen-a' };
    const b = { identity: 'admin:u1', generation: 'gen-b' };
    s.establish(a);
    expect(s.apply({ count: 3, generatedAt: 100, ...a }).count).toBe(3);
    s.clear(a); // 登出清除 A
    s.establish(b); // 新登入 B
    expect(s.apply({ count: 5, generatedAt: 200, ...b }).count).toBe(5);
    // 舊世代清除/更新/establish 都不得動 B
    expect(s.clear(a).count).toBe(5);
    expect(s.apply({ count: 9, generatedAt: 999, ...a }).count).toBe(5);
    expect(s.establish(a).generation).toBe('gen-b');
    expect(s.apply({ count: 6, generatedAt: 300, ...b }).count).toBe(6);
    // 當前世代清除才清；清除後未核實的同世代 establish 不復活，伺服器核實後才可
    expect(s.clear(b).count).toBe(0);
    expect(s.establish(b).generation).toBeNull();
    expect(s.apply({ count: 6, generatedAt: 400, ...b }).count).toBe(0);
    s.establish({ ...b, verified: true });
    expect(s.apply({ count: 2, generatedAt: 500, ...b }).count).toBe(2);
  });
  test('device sessions are per-identity; logout revokes current token only', () => {
    const store = new DeviceSessionStore({ now: () => 1700000000000 });
    const a = store.issue('phone', 'admin:u1');
    const b = store.issue('tablet', 'admin:u2');
    expect(store.list('admin:u1').map(d => d.id)).toEqual([a.device.id]);
    expect(store.revokeAll('admin:u1')).toBe(1);
    expect(store.touch(a.token)).toBeNull();
    expect(store.touch(b.token)).toBeTruthy();
    expect(store.revokeToken(b.token)).toBe(true);
    expect(store.touch(b.token)).toBeNull();
  });
  test('badge-count.js copy is deleted, count stays in B segment only', () => {
    expect(fs.existsSync(path.join(__dirname, '../../../hub-app/lib/badge-count.js'))).toBe(false);
    const b = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub-app1420.js'), 'utf8');
    expect(b).toContain('countNeedsHank');
  });
  test('icon files are PNGs of the declared size', () => {
    const icons = [['hub-192.png', 192], ['hub-512.png', 512], ['hub-maskable-512.png', 512], ['hub-180.png', 180]];
    for (const [name, size] of icons) {
      const dir = path.join(__dirname, '../../../hub-app/pwa/icons');
      // .b64 存在＝connector 推的新版圖示（中字封口重畫版）待 Mac 解碼，優先驗它。
      let body; try { body = Buffer.from(fs.readFileSync(path.join(dir, name + '.b64'), 'utf8').trim(), 'base64'); }
      catch (_) { body = fs.readFileSync(path.join(dir, name)); }
      expect(body.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect(body.readUInt32BE(16)).toBe(size);
      expect(body.readUInt32BE(20)).toBe(size);
    }
    const launcherDir = path.join(__dirname, '../../../hub-app/android/app/src/main/res/mipmap-xxxhdpi');
    let launcher; try { launcher = Buffer.from(fs.readFileSync(path.join(launcherDir, 'ic_launcher.png.b64'), 'utf8').trim(), 'base64'); }
    catch (_) { launcher = fs.readFileSync(path.join(launcherDir, 'ic_launcher.png')); }
    expect(launcher.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    // 中字口四邊封口重畫版（Mac event47871-5）：512 與 launcher 同版雜湊鎖定，
    // 換圖須連同此雜湊一起更新並交 muse-36/Dot 親看。
    const crypto = require('crypto');
    const sha = b => crypto.createHash('sha256').update(b).digest('hex');
    const icon512 = Buffer.from(fs.readFileSync(path.join(__dirname,
      '../../../hub-app/pwa/icons/hub-512.png.b64'), 'utf8').trim(), 'base64');
    expect(sha(icon512)).toBe('75678db6e688533052ba7c597bb19f07e3cd7c3f23bd6b13e2535cacd923f7aa');
    expect(sha(launcher)).toBe(sha(icon512));
  });
});

describe('hub-app MainActivity hardening (1420 A)', () => {
  const kt = fs.readFileSync(path.join(__dirname, '../../../hub-app/android/app/src/main/java/com/hank/hub/MainActivity.kt'), 'utf8');
  test('does not accept hub_url from other apps, only fixed alerts flag', () => {
    expect(kt).not.toContain('getStringExtra');
    expect(kt).toContain('getBooleanExtra(EXTRA_OPEN_ALERTS');
    expect(kt).toContain('EXTRA_OPEN_ALERTS');
    expect(kt).toContain('ALERTS_URL');
  });
  test('shouldOverrideUrlLoading only allows hub path, non-https blocked', () => {
    expect(kt).toContain('startsWith("/AiHankApps/hub/")');
    expect(kt).toContain('if (u.scheme == "https")');
    expect(kt).toContain('Intent.ACTION_VIEW'); // other https goes to the system browser
  });
  test('BadgeNotifier opens alerts via the fixed flag, never a URL extra', () => {
    const kt2 = fs.readFileSync(path.join(__dirname, '../../../hub-app/android/app/src/main/java/com/hank/hub/BadgeNotifier.kt'), 'utf8');
    expect(kt2).toContain('putExtra(MainActivity.EXTRA_OPEN_ALERTS, true)');
    expect(kt2).not.toContain('hub_url');
  });
  test('native badge sync: generatedAt guard, clear on logout page, FCM registration wired', () => {
    const dir = path.join(__dirname, '../../../hub-app/android/app/src/main/java/com/hank/hub');
    const badge = fs.readFileSync(path.join(dir, 'BadgeNotifier.kt'), 'utf8');
    const main = fs.readFileSync(path.join(dir, 'MainActivity.kt'), 'utf8');
    const msg = fs.readFileSync(path.join(dir, 'HubMessagingService.kt'), 'utf8');
    const reg = fs.readFileSync(path.join(dir, 'PushRegistrar.kt'), 'utf8');
    expect(badge).toContain('fun applyCount');
    expect(badge).toContain('generatedAt < prefs.getLong("generatedAt"');
    expect(badge).toContain('fun clearAll');
    expect(badge).toContain('fun establish');
    expect(badge).toContain('generation != storedGeneration'); // 舊世代延遲更新不套用
    expect(msg).toContain('msg.data["generation"]');
    expect(main).toContain('HubNativeBadge');
    expect(main).toContain('"/AiHankApps/hub/login"');
    expect(main).toContain('PushRegistrar.registerIfPossible');
    expect(msg).toContain('badgeClear');
    // Dot剩兩項2：清除類推播帶世代核實、建立核實當前世代、退休世代不覆蓋
    expect(msg).toContain('clearVerified(this, msg.data["identity"], msg.data["generation"])');
    expect(badge).toContain('fun clearVerified');
    expect(badge).toContain('fun clearFor');
    expect(badge).toContain('verifyCurrentGeneration');
    expect(badge).toContain('/api/aihankapps/hub/app/me');
    expect(badge).toContain('"retired"');
    expect(main).toContain('fun clear(identity: String, generation: String)');
    expect(msg).toContain('PushRegistrar.registerIfPossible');
    expect(reg).toContain('/api/aihankapps/hub/app/push-registrations');
    expect(reg).not.toContain('Log.');
  });
});
