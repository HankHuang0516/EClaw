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
    expect(s.apply({ count: 0, generatedAt: 1 }).showBadge).toBe(false);
    expect(s.apply({ count: 3, generatedAt: 2 }).count).toBe(3);
    expect(s.apply({ count: null, generatedAt: 3 }).count).toBe(3);
    expect(s.apply({ count: 2, generatedAt: 4 }).count).toBe(2);
    expect(s.apply({ count: 3, generatedAt: 3 }).count).toBe(2);
    expect(s.apply({ count: 0, generatedAt: 5 }).showBadge).toBe(false);
  });
  test('badge-count.js copy is deleted, count stays in B segment only', () => {
    expect(fs.existsSync(path.join(__dirname, '../../../hub-app/lib/badge-count.js'))).toBe(false);
    const b = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub-app1420.js'), 'utf8');
    expect(b).toContain('countNeedsHank');
  });
  test('icon .b64 files decode to PNGs of the declared size (true files await assets.decode)', () => {
    const icons = [['hub-192.png', 192], ['hub-512.png', 512], ['hub-maskable-512.png', 512], ['hub-180.png', 180]];
    for (const [name, size] of icons) {
      const dir = path.join(__dirname, '../../../hub-app/pwa/icons');
      let body; try { body = fs.readFileSync(path.join(dir, name)); }
      catch (_) { body = Buffer.from(fs.readFileSync(path.join(dir, name + '.b64'), 'utf8').trim(), 'base64'); }
      expect(body.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect(body.readUInt32BE(16)).toBe(size);
      expect(body.readUInt32BE(20)).toBe(size);
    }
    const launcher = Buffer.from(fs.readFileSync(path.join(__dirname,
      '../../../hub-app/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png.b64'), 'utf8').trim(), 'base64');
    expect(launcher.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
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
});
